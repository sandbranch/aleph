import { describe, expect, it } from 'vitest'
import { names, runtimeProblems } from './check-runtime-dependencies.js'

const code = [
  'import Database from "better-sqlite3";',
  'const loro = require$1("loro-crdt");',
  "const source = createRequire(import.meta.url).resolve('@mozilla/readability/Readability.js');",
  'import { app } from "electron";',
  'const languages = [{ org: "typescript", names: ["typescript", "ts", "tsx"] }];',
].join('\n')

describe('check-runtime-dependencies', () => {
  it('finds a package by the specifier it is loaded with, a path inside it too, not by a longer name', () => {
    expect(names(code, 'loro-crdt')).toBe(true)
    expect(names(code, '@mozilla/readability')).toBe(true)
    expect(names(code, 'better-sqlite')).toBe(false)
  })

  it('finds every way a module is loaded', () => {
    for (const load of [
      'import "pbf";',
      'export * from "pbf";',
      'import{a}from"pbf";',
      "await import('pbf')",
      'require("pbf/index.js")',
      'require$1("pbf")',
      'require.resolve("pbf")',
    ]) {
      expect(names(load, 'pbf'), load).toBe(true)
    }
  })

  it('takes a plain string for no module: a code block language named as a package is', () => {
    expect(names(code, 'typescript')).toBe(false)
    expect(names(code, 'tsx')).toBe(false)
    expect(names('path.join(root, "node_modules", "dugite", "git")', 'dugite')).toBe(false)
  })

  it('passes when the dependencies are exactly what the code loads', () => {
    expect(runtimeProblems(code, ['better-sqlite3', 'loro-crdt', '@mozilla/readability'], ['electron', 'react', 'typescript', 'tsx'], ['loro-crdt'])).toEqual(
      [],
    )
  })

  it('names a loaded devDependency, which the package would lack', () => {
    expect(runtimeProblems(code, ['better-sqlite3', '@mozilla/readability'], ['loro-crdt'])).toEqual([
      'loro-crdt: loaded by the main process or preload, so it must be a dependency',
    ])
  })

  it('names a dependency nothing loads, which only makes the package bigger', () => {
    expect(runtimeProblems(code, ['better-sqlite3', 'loro-crdt', '@mozilla/readability', 'react'], [])).toEqual([
      'react: a dependency the main process and preload never load; a devDependency keeps it out of the package',
    ])
  })

  it('names a package that cannot be bundled and is no dependency, though the bundled code no longer loads it', () => {
    expect(runtimeProblems('bundled()', [], ['loro-crdt'], ['loro-crdt'])).toEqual([
      'loro-crdt: native or WebAssembly, so it must be a dependency: as a devDependency it is bundled, and its binary is left behind',
    ])
  })
})
