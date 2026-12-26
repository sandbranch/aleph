// The index's schema changes after the baseline (`../schema.ts`), in order.
//
// The migration at position i takes an index from version
// BASELINE_VERSION + i to the next. Forward-only (CLAUDE.md rule 6): a change
// is a new function at the end of the list, never an edit to one already in
// it. The version is SQLite's `user_version`.

import type { Database } from 'better-sqlite3'
import { BASELINE_SCHEMA, BASELINE_VERSION } from '../schema.js'
import { v2 } from './v2.js'
import { v3 } from './v3.js'
import { v4 } from './v4.js'
import { v5 } from './v5.js'
import { v6 } from './v6.js'
import { v7 } from './v7.js'
import { v8 } from './v8.js'
import { v9 } from './v9.js'
import { v10 } from './v10.js'
import { v11 } from './v11.js'
import { v12 } from './v12.js'
import { v13 } from './v13.js'
import { v14 } from './v14.js'
import { v15 } from './v15.js'
import { v16 } from './v16.js'
import { v17 } from './v17.js'
import { v18 } from './v18.js'
import { v19 } from './v19.js'
import { v20 } from './v20.js'
import { v21 } from './v21.js'
import { v22 } from './v22.js'
import { v23 } from './v23.js'
import { v24 } from './v24.js'
import { v25 } from './v25.js'
import { v26 } from './v26.js'
import { v27 } from './v27.js'
import { v28 } from './v28.js'
import { v29 } from './v29.js'
import { v30 } from './v30.js'
import { v31 } from './v31.js'
import { v32 } from './v32.js'
import { v33 } from './v33.js'
import { v34 } from './v34.js'
import { v35 } from './v35.js'
import { v36 } from './v36.js'
import { v37 } from './v37.js'
import { v38 } from './v38.js'
import { v39 } from './v39.js'
import { v40 } from './v40.js'
import { v41 } from './v41.js'
import { v42 } from './v42.js'
import { v43 } from './v43.js'
import { v44 } from './v44.js'
import { v45 } from './v45.js'
import { v46 } from './v46.js'
import { v47 } from './v47.js'
import { v48 } from './v48.js'
import { v49 } from './v49.js'
import { v50 } from './v50.js'
import { v51 } from './v51.js'
import { v52 } from './v52.js'
import { v53 } from './v53.js'
import { v54 } from './v54.js'
import { v55 } from './v55.js'
import { v56 } from './v56.js'
import { v57 } from './v57.js'
import { v58 } from './v58.js'
import { v59 } from './v59.js'
import { v60 } from './v60.js'
import { v61 } from './v61.js'
import { v62 } from './v62.js'
import { v63 } from './v63.js'
import { v64 } from './v64.js'
import { v65 } from './v65.js'
import { v66 } from './v66.js'
import { v67 } from './v67.js'
import { v68 } from './v68.js'
import { v69 } from './v69.js'
import { v70 } from './v70.js'
import { registerIndexFunctions } from '../links.js'
import { registerQueryFunctions } from '../query-functions.js'
import { present } from '@aleph/shared'

const MIGRATIONS: ReadonlyArray<(db: Database) => void> = [
  v2,
  v3,
  v4,
  v5,
  v6,
  v7,
  v8,
  v9,
  v10,
  v11,
  v12,
  v13,
  v14,
  v15,
  v16,
  v17,
  v18,
  v19,
  v20,
  v21,
  v22,
  v23,
  v24,
  v25,
  v26,
  v27,
  v28,
  v29,
  v30,
  v31,
  v32,
  v33,
  v34,
  v35,
  v36,
  v37,
  v38,
  v39,
  v40,
  v41,
  v42,
  v43,
  v44,
  v45,
  v46,
  v47,
  v48,
  v49,
  v50,
  v51,
  v52,
  v53,
  v54,
  v55,
  v56,
  v57,
  v58,
  v59,
  v60,
  v61,
  v62,
  v63,
  v64,
  v65,
  v66,
  v67,
  v68,
  v69,
  v70,
]

/** The version this build's index has once every migration has run. */
export const INDEX_VERSION = BASELINE_VERSION + MIGRATIONS.length

/**
 * An index this build can't bring up to date: one made before the baseline,
 * or by a newer build. The open rebuilds it from the org file, keeping what
 * lives only in the index (`../../open-workspace.ts`).
 */
export class IndexVersionMismatch extends Error {
  constructor(readonly found: number) {
    super(`the index is at version ${found}; this build reads ${BASELINE_VERSION} to ${INDEX_VERSION}`)
  }
}

/**
 * Create the baseline in an empty index, then run what comes after it. Every
 * connection that writes the index comes through here, so here it registers
 * the functions the index's triggers call (`../links.ts`), and those a
 * search's statements call (`../query-functions.ts`).
 */
export function runMigrations(db: Database): void {
  registerIndexFunctions(db)
  registerQueryFunctions(db)
  let version = db.pragma('user_version', { simple: true }) as number
  if (version === 0) {
    const tables = db.prepare("SELECT COUNT(*) FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'").pluck().get() as number
    if (tables > 0) throw new IndexVersionMismatch(0)
    db.transaction(() => {
      db.exec(BASELINE_SCHEMA)
      db.pragma(`user_version = ${BASELINE_VERSION}`)
    })()
    version = BASELINE_VERSION
  }
  if (version < BASELINE_VERSION || version > INDEX_VERSION) throw new IndexVersionMismatch(version)
  for (let v = version; v < INDEX_VERSION; v++) {
    db.transaction(() => {
      present(MIGRATIONS[v - BASELINE_VERSION])(db)
      db.pragma(`user_version = ${v + 1}`)
    })()
  }
}
