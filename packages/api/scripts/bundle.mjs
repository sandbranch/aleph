// The instance as one file, which needs no `node_modules` to run (the N3 plan's D28).
// `pnpm --dir packages/api bundle` writes `dist/instance.mjs`, or the path given as the first
// argument. The Dockerfile and `src/bundle.test.ts` run it.

import path from 'node:path'
import { build } from 'esbuild'

const packageFolder = path.resolve(import.meta.dirname, '..')

await build({
  absWorkingDir: packageFolder,
  entryPoints: ['src/index.ts'],
  outfile: path.resolve(process.argv[2] ?? path.join(packageFolder, 'dist/instance.mjs')),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
})
