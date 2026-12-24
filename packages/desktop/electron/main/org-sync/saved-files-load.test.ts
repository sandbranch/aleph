// A load reads back what a save wrote (test audit O3). The saves are held to a
// full render of the same serializer (org-writer.test.ts), so a change to what
// the serializer writes, or to what the parser reads, made alike on both sides
// passes them. Here each check of the writer's cases also loads the files into
// a fresh index and writes that index out again: a key the files carry and a
// load misreads, or drops, shows as another text.
//
// Not for the random walks: a load of what they write differs for an other name
// set on a Calendar month (written, not read back), a link to a day (labelled
// by the day's name as a load derives it) and the Calendar's own file;
// document.test.ts holds the walks' saved files to the document's.

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Database } from 'better-sqlite3'
import { joinFolder } from '@aleph/org'
import { hostTimeZone } from '@aleph/shared'
import { SOURCE } from '../../../test-support/writer-workspace.js'
import { SCENARIOS } from '../../../test-support/scenarios.js'
import { openDatabase } from '../db/index.js'
import type { Ctx } from '../services/context.js'
import { loadWorkspace } from './load.js'
import { renderFolder, renderWorkspace } from './sync.js'
import { renderTrash } from './trash-render.js'
import { throughFolder } from './test-support.js'

/**
 * The steps of the cases from which a load of the files writes other text than the files hold, by the files'
 * design: a row whose whole text is one link is the file's placement line and loads as a place of its node;
 * a value with a text of its own is written as a line and loads as a block with an id, which the next save
 * writes with its drawer. The checks after one do not load.
 */
const LOAD_READS_OTHERWISE = new Set(['a row of one link', 'two values'])

const ZONE = hostTimeZone()

let dir: string
let db: Database
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'aleph-saved-load-'))
  db = openDatabase(dir)
  loadWorkspace(db, throughFolder(SOURCE, ZONE), { zone: ZONE })
})
afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

/** The first file and line where a load of the files the index saves writes other text, '' when none does. */
function loadDiffers(index: Database): string {
  const saved = renderFolder(index).files
  const trash = renderTrash(index, renderWorkspace(index).written).text
  const again = mkdtempSync(join(tmpdir(), 'aleph-saved-load-again-'))
  const fresh = openDatabase(again)
  try {
    loadWorkspace(fresh, joinFolder(saved).text, { zone: ZONE, trash })
    const loaded = renderFolder(fresh).files
    for (const path of [...new Set([...saved.keys(), ...loaded.keys()])].sort()) {
      const before = saved.get(path)
      const after = loaded.get(path)
      if (before === undefined || after === undefined) return `${path}: ${before === undefined ? 'only a load writes it' : 'a load writes no such file'}`
      if (before === after) continue
      const a = before.split('\n')
      const b = after.split('\n')
      const at = Math.max(
        0,
        a.findIndex((line, i) => line !== b[i]),
      )
      return `${path} differs at line ${String(at + 1)}\n  saved: ${a[at] ?? '(end)'}\n  load:  ${b[at] ?? '(end)'}`
    }
    return ''
  } finally {
    fresh.close()
    rmSync(again, { recursive: true, force: true })
  }
}

describe('a load of the files the saves leave', () => {
  for (const [name, run] of SCENARIOS) {
    it(`writes them out again as they were, after ${name}`, () => {
      let loading = true
      run({ db, requestOrgSync: () => {} } satisfies Ctx, (label) => {
        if (LOAD_READS_OTHERWISE.has(label)) loading = false
        expect(loading ? loadDiffers(db) : '', `${label}: a load of the saved files`).toBe('')
      })
    })
  }
})
