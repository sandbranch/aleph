import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { defineConfig } from '@playwright/test'

// No app a spec opens reads or writes Claude Desktop's own settings file
// (docs/plans/claude-desktop-setup.md): every launch, the ones that pass
// process.env as it is among them, looks for it in a folder that doesn't
// exist, unless the spec names a stand-in of its own.
process.env['ALEPH_CLAUDE_DESKTOP_DIR'] = join(tmpdir(), 'aleph-e2e-no-claude-desktop')

// End-to-end tests drive the PACKAGED app (`pnpm package`) against a
// throwaway workspace. They are deliberately outside `vitest`'s `test`
// script: they need a build, they take seconds rather than milliseconds,
// and per CLAUDE.md tests are an on-demand tool, never a gate.
//
//   pnpm package && pnpm test:e2e
export default defineConfig({
  testDir: './e2e',
  // Each test launches its own Electron process against its own user-data
  // dir. Serial keeps the machine sane and the failures readable.
  workers: 1,
  fullyParallel: false,
  timeout: 90_000,
  expect: { timeout: 10_000 },
  reporter: [['list']],
})
