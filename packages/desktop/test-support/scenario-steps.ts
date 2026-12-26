// The steps each of the walk's fixed cases writes (`scenarios.ts`), for a test
// file that makes a test of each step, so that no test's time grows with its
// scenario's steps (#1947, #1962). vitest has to be told every test as it
// collects a file, and a scenario's steps are known by running it.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DB_FILENAME, openDatabase } from '../electron/main/db/index.js'
import { loadWorkspace } from '../electron/main/org-sync/load.js'
import { SCENARIOS } from './scenarios.js'
import { SOURCE, type Check } from './writer-workspace.js'
import type { Ctx } from '../electron/main/services/context.js'

export interface Scenario {
  name: string
  run: (ctx: Ctx, check: Check) => void
  /** The label of each step it writes, in order. */
  steps: readonly string[]
}

/** Each scenario with its steps, read by running it once, on an index of its own holding the walk's fixture. */
export function scenarioSteps(): Scenario[] {
  const root = mkdtempSync(join(tmpdir(), 'aleph-scenario-steps-'))
  try {
    const first = openDatabase(root)
    loadWorkspace(first, SOURCE)
    const image = first.serialize()
    first.close()
    return SCENARIOS.map(([name, run], i) => {
      const dir = join(root, String(i))
      mkdirSync(dir)
      writeFileSync(join(dir, DB_FILENAME), image)
      const db = openDatabase(dir)
      try {
        const steps: string[] = []
        run({ db, requestOrgSync: () => {} }, (label) => steps.push(label))
        return { name, run, steps }
      } finally {
        db.close()
      }
    })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}
