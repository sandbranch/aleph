#!/usr/bin/env -S npx tsx
// The inventory of the tests (docs/plans/test-audit.md, step 2). Every session of
// the test audit, and the cleanup after it, starts from the same map: each test
// file with its titles, imports, mocks and dates, each source file the tests
// import, each IPC channel with the tests that name it, and the class names the
// specs look for that the renderer no longer holds.
//
//   pnpm test:inventory         writes docs/quality/test-inventory.json
//
// It reads tracked files only, so a run on one commit gives one file: two runs
// write the same bytes. The rules are in test-inventory-lib.ts.
//
// The file stays out of git (since 2026-12-24): run the command for a current
// map. It holds the commit that last touched each test, so a commit that
// changes a test can't hold an up-to-date copy of it, and the copy that was
// committed fell 9,756 lines behind with nothing to say so. A shallow clone
// (the cloud's) is refused, because its first and last commits would be wrong.
import fs from 'node:fs'
import path from 'node:path'
import { git, repoRoot } from './files'
import { buildInventory, type Inventory } from './test-inventory-lib'

const root = repoRoot()
const OUT = path.join(root, 'docs/quality/test-inventory.json')

function tracked(pathspec: string[]): string[] {
  return git(root, ['ls-files', '-z', '--', ...pathspec])
    .split('\0')
    .filter((f) => f !== '' && fs.existsSync(path.join(root, f)))
    .sort()
}

function readAll(files: string[]): Map<string, string> {
  return new Map(files.map((f) => [f, fs.readFileSync(path.join(root, f), 'utf8')]))
}

function read(file: string): string {
  return fs.readFileSync(path.join(root, file), 'utf8')
}

export function measure(): Inventory {
  const ts = tracked(['packages', 'scripts/quality']).filter((f) => /\.(ts|tsx)$/.test(f) && !f.endsWith('.d.ts') && !f.includes('/fixtures/'))
  const gitLog = git(root, ['-c', 'core.quotepath=off', 'log', '--no-renames', '--name-only', '--format=@@%h%x09%cs', '--', 'packages', 'scripts/quality'])
  return buildInventory({
    files: readAll(ts),
    rendererFiles: readAll(tracked(['packages/desktop/src'])),
    gitLog,
    suppressions: JSON.parse(read('eslint-suppressions.json')) as Record<string, Record<string, { count: number }>>,
    activityChannelsText: read('packages/desktop/electron/main/services/activity-channels.ts'),
    registryText: read('packages/desktop/electron/main/ipc/registry.ts'),
    ipcText: read('packages/desktop/src/lib/ipc.ts'),
  })
}

if (git(root, ['rev-parse', '--is-shallow-repository']).trim() === 'true') {
  console.error("test-inventory: this clone is shallow, so each file's first and last commit would be wrong. Run `git fetch --unshallow` first.")
  process.exit(1)
}
const text = `${JSON.stringify(measure(), null, 1)}\n`
fs.writeFileSync(OUT, text)
const inv = JSON.parse(text) as Inventory
const counts = Object.entries(inv.counts)
  .map(([a, n]) => `${a} ${String(n)}`)
  .join(', ')
console.log(`test-inventory: ${counts}; ${String(Object.keys(inv.sourceFiles).length)} source files tested; ${String(inv.channels.length)} channels`)
console.log(`  class names missing from the renderer: ${String(inv.classSelectors.missing.length)} of ${String(inv.classSelectors.looked)}`)
console.log(`  wrote ${path.relative(root, OUT)}`)
