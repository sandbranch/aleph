// A test leaves nothing in the system's temp folder (macedotavares/aleph-backlog#1867, the
// rule of 2026-11-14 on temp folders). Read from the source, since a full run to look at the
// folder afterwards takes hours: every test file that makes a temp folder also removes one,
// and no e2e spec makes one as its module loads. Playwright loads a spec in its listing and
// in every worker, and only the worker that runs the tests reaches `afterAll`, so a folder
// made at the top of a spec is left behind by the others.

import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

const testFiles = execFileSync('git', ['ls-files', '*.test.ts', '*.test.tsx', '*.test.mjs', '*.spec.ts'], { cwd: root, encoding: 'utf8' })
  .split('\n')
  .filter((file) => file !== '' && file !== 'scripts/quality/temp-cleanup.test.ts')

const MAKES = /\bmkdtemp(Sync)?\(/
const REMOVES = /\b(rmSync|rm|rmdirSync)\(|rimraf/
/** A folder made on a line that starts at the left margin: as the module loads, in no test or hook. */
const AT_LOAD = /^(export )?(const|let|var) [^\n]*\bmkdtemp(Sync)?\(/m

describe('the temp folders the tests make', () => {
  const made = testFiles.filter((file) => MAKES.test(readFileSync(path.join(root, file), 'utf8')))

  it('are removed by the file that made them', () => {
    const keeps = made.filter((file) => !REMOVES.test(readFileSync(path.join(root, file), 'utf8')))
    expect(keeps).toEqual([])
  })

  it('are made inside a test or a hook in an e2e spec, never as the module loads', () => {
    const atLoad = made.filter((file) => file.endsWith('.spec.ts') && AT_LOAD.test(readFileSync(path.join(root, file), 'utf8')))
    expect(atLoad).toEqual([])
  })
})
