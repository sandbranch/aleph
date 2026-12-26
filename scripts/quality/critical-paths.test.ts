// Holds CLAUDE.md's "Critical paths that must have tests": each path that is built names the
// test files that hold it, and each path not yet built is watched, so the phase that builds it
// is told to add its tests. The mapping comes from the 2026-12-03 test audit's section 2
// (docs/archive/test-audit.md).

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const claudeMd = readFileSync(path.join(root, 'CLAUDE.md'), 'utf8').replace(/\s+/g, ' ')
const main = 'packages/desktop/electron/main'

/** A built path: the words CLAUDE.md uses for it, and the test files that hold it. */
const BUILT: { words: string; tests: string[] }[] = [
  { words: 'block promotion and demotion', tests: [`${main}/services/library-filing.test.ts`, `${main}/services/library-home.test.ts`] },
  { words: 'version creation and pruning', tests: [`${main}/history/workspace-history.test.ts`] },
  { words: 'orphan detachment on trash', tests: [`${main}/services/trash-view.test.ts`, `${main}/services/value-parity.test.ts`] },
  { words: 'embed edit propagation', tests: [`${main}/services/template-copies.test.ts`, `${main}/services/code-blocks.test.ts`] },
  {
    words: "org files' sync into the index",
    tests: [`${main}/org-sync/kept-index.test.ts`, `${main}/org-sync/org-writer.test.ts`, `${main}/org-sync/clone-repairs.test.ts`],
  },
  {
    words: "related blocks' ranking",
    tests: [`${main}/services/related.test.ts`, `${main}/services/related-frame.test.ts`, `${main}/semantic/related-vector.test.ts`],
  },
  {
    words: 'device approval and removal',
    tests: [
      'packages/identity/src/statements.test.ts',
      `${main}/identity/service.test.ts`,
      `${main}/identity/service-folder.test.ts`,
      `${main}/identity/service-holders.test.ts`,
      `${main}/identity/folder-file.test.ts`,
      `${main}/identity/folder-scan.test.ts`,
    ],
  },
  {
    words: 'identity recovery',
    tests: ['packages/identity/src/recovery.test.ts', `${main}/identity/service.test.ts`, `${main}/identity/service-recovery.test.ts`],
  },
  {
    words: 'block signing and verification',
    tests: [
      'packages/identity/src/signed-block.test.ts',
      'packages/identity/src/signed-block-vectors.test.ts',
      `${main}/identity/signed-block-vectors.test.ts`,
      'packages/api/src/services/signed-block-vectors.test.ts',
      'packages/api/src/vectors-routes.test.ts',
    ],
  },
  {
    words: 'handle resolution',
    tests: ['packages/api/src/services/handles.test.ts', 'packages/api/src/contract.test.ts', 'packages/api/src/vectors-routes.test.ts'],
  },
  {
    words: 'publishing and unpublishing',
    tests: ['packages/api/src/services/published-blocks.test.ts', 'packages/api/src/contract.test.ts', 'packages/api/src/vectors-routes.test.ts'],
  },
  { words: "every route of the instance's api that writes", tests: ['packages/api/src/contract.test.ts', 'packages/api/src/vectors-routes.test.ts'] },
]

/** A path not built yet: the words CLAUDE.md uses, and the file name that would show its first code. */
const NOT_BUILT: { words: string; sign: RegExp }[] = []

const sourceFiles = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? sourceFiles(path.join(dir, e.name)) : [path.join(dir, e.name)]))

describe('CLAUDE.md critical paths', () => {
  it.each(BUILT)('$words: CLAUDE.md names it and its test files exist', ({ words, tests }) => {
    expect(claudeMd.toLowerCase()).toContain(words)
    for (const file of tests) expect(existsSync(path.join(root, file)), file).toBe(true)
  })

  it.each(NOT_BUILT)('$words: still not built, or its tests join BUILT', ({ words, sign }) => {
    expect(claudeMd.toLowerCase()).toContain(words)
    const hits = sourceFiles(path.join(root, 'packages/api/src'))
      .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
      .filter((f) => sign.test(path.basename(f)))
    expect(hits, `packages/api now holds code for "${words}": add its test files to BUILT in this file`).toEqual([])
  })
})
