// A code block's language in the phone's snapshot (backlog #1781,
// `snapshot-code.ts`): the id of the bundled language its header names, and
// nothing for a header that names one the app doesn't colour. A header that
// names none gives the language the Mac guesses (backlog #1791).

import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CODE_LANGUAGES, hostTimeZone, present, snapshotProblems, type GraphSnapshot } from '@aleph/shared'
import { openWorkspaceIndex } from '../open-workspace.js'
import { loadWorkspace } from './load.js'
import { loadSerializeData } from './serialize-data.js'
import { buildSnapshot } from './snapshot.js'
import { detectLanguage } from '@aleph/shared/code-detect'
import { GUESSES_KEPT, forgetGuesses, loadGuesses, saveGuesses, snapshotCode } from './snapshot-code.js'
import { writeFolderText } from './test-support.js'

// The guess is the real one, counted.
vi.mock('@aleph/shared/code-detect', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@aleph/shared/code-detect')>()
  return { ...actual, detectLanguage: vi.fn(actual.detectLanguage) }
})

const STAMP = '[2026-09-30 Wed 12:00]'
const id = (n: number) => `c1000000-0000-4000-a000-0000000000${String(n).padStart(2, '0')}`

const h = (lvl: number, title: string, at: string, extra = '') =>
  `${'*'.repeat(lvl)} ${title}\n:PROPERTIES:\n:ID: ${at}\n:CREATED: ${STAMP}\n:UPDATED: ${STAMP}\n${extra}:END:\n`
const code = (title: string, at: string, header: string, body: string) =>
  h(3, title, at, ':KIND: code\n') + `#+begin_src${header === '' ? '' : ` ${header}`}\n${body}\n#+end_src\n`

const PYTHON = 'def greet(name):\n    return f"hello, {name}"\n\nprint(greet("x"))'

// Python with a switch, an alias of TypeScript, a language the app lacks, no language, and a plain row.
const SOURCE =
  h(1, 'Root', '00000000-0000-0000-0000-000000000001') +
  h(2, 'Home', '00000000-0000-0000-0000-000000000008') +
  code('py', id(1), 'python :results output', 'print(1)') +
  code('ts', id(2), 'tsx', 'let a = 1') +
  code('haskell', id(3), 'haskell', 'main = pure ()') +
  code('bare', id(4), '', 'plain words') +
  code('guess', id(6), '', PYTHON) +
  h(3, 'Not code', id(5)) +
  h(2, 'Calendar', '00000000-0000-0000-0000-000000000003')

let dir: string | null = null
afterEach(() => {
  forgetGuesses()
  vi.restoreAllMocks()
  if (dir !== null) rmSync(dir, { recursive: true, force: true })
  dir = null
})

function snapshot(): GraphSnapshot {
  dir = mkdtempSync(join(tmpdir(), 'aleph-snapshot-code-'))
  const folder = join(dir, 'w')
  writeFolderText(folder, SOURCE)
  const load = (db: Parameters<typeof loadWorkspace>[0], content: string, trash: string) => {
    loadWorkspace(db, content, { trash })
  }
  const opened = openWorkspaceIndex(join(dir, 'index'), folder, { load, loadVersion: 'b', zone: hostTimeZone() })
  if (!opened.ok) throw opened.error
  const ctx = { db: opened.db, requestOrgSync: () => {} }
  return present(buildSnapshot(ctx, loadSerializeData(ctx.db)))
}

describe('a code block carries its language (backlog #1781)', () => {
  it('names the bundled language the header names, and none otherwise', () => {
    const s = snapshot()
    const n = s.nodes
    expect(present(n[id(1)]).codeLanguage).toBe('python')
    expect(present(n[id(2)]).codeLanguage).toBe('typescript')
    expect(present(n[id(3)])).not.toHaveProperty('codeLanguage')
    expect(present(n[id(4)])).not.toHaveProperty('codeLanguage')
    expect(present(n[id(5)])).not.toHaveProperty('codeLanguage')
    expect(present(n[id(6)]).codeLanguage).toBe('python')
    expect(snapshotProblems(s)).toEqual([])
  })

  it('reads every Org name of every bundled language', () => {
    for (const lang of CODE_LANGUAGES) {
      for (const name of [lang.org, ...lang.names]) expect(snapshotCode('code', name, PYTHON)).toEqual({ codeLanguage: lang.id })
    }
    expect(snapshotCode('code', 'C++ -n', PYTHON)).toEqual({ codeLanguage: 'cpp' })
    expect(snapshotCode('quote', 'python', PYTHON)).toEqual({})
    expect(snapshotCode('code', undefined, '')).toEqual({})
  })
})

describe("a block with no language named carries the Mac's guess (backlog #1791)", () => {
  const SQL = 'SELECT id, name FROM users WHERE id = 1 ORDER BY name;'

  it('guesses from the code, as the renderer does', () => {
    expect(snapshotCode('code', undefined, PYTHON)).toEqual({ codeLanguage: 'python' })
    expect(snapshotCode('code', '', SQL)).toEqual({ codeLanguage: 'sql' })
  })

  it('keeps a guess while the text stays, and guesses again when it changes', () => {
    const guess = vi.mocked(detectLanguage)
    guess.mockClear()
    expect(snapshotCode('code', undefined, PYTHON)).toEqual({ codeLanguage: 'python' })
    expect(snapshotCode('code', undefined, PYTHON)).toEqual({ codeLanguage: 'python' })
    expect(guess).toHaveBeenCalledTimes(1)
    expect(snapshotCode('code', undefined, SQL)).toEqual({ codeLanguage: 'sql' })
    expect(snapshotCode('code', undefined, SQL)).toEqual({ codeLanguage: 'sql' })
    expect(guess).toHaveBeenCalledTimes(2)
  })

  it('keeps a weak guess too, and a named header never guesses', () => {
    const guess = vi.mocked(detectLanguage)
    guess.mockClear()
    snapshotCode('code', undefined, 'just some words here')
    snapshotCode('code', undefined, 'just some words here')
    snapshotCode('code', 'python', SQL)
    expect(guess).toHaveBeenCalledTimes(1)
  })

  it('writes none for a guess too weak to count, and for a language the Mac lacks', () => {
    expect(snapshotCode('code', undefined, 'this is just some text that is not code at all')).toEqual({})
    expect(snapshotCode('code', undefined, 'hi')).toEqual({})
    expect(snapshotCode('code', 'haskell', PYTHON)).toEqual({})
  })
})

describe('guesses kept between launches (backlog #1791)', () => {
  const SQL = 'SELECT id, name FROM users WHERE id = 1 ORDER BY name;'
  const WEAK = 'just some words here'
  const file = () => join(present(dir), 'code-guesses.json')
  const launch = () => {
    dir = mkdtempSync(join(tmpdir(), 'aleph-code-guesses-'))
    forgetGuesses()
    loadGuesses(dir)
  }

  it('makes no guess on a second launch for text it kept, a weak guess included', async () => {
    launch()
    snapshotCode('code', undefined, PYTHON)
    snapshotCode('code', undefined, SQL)
    snapshotCode('code', undefined, WEAK)
    await saveGuesses()
    const kept = JSON.parse(readFileSync(file(), 'utf8')) as Record<string, string | null>
    expect(Object.values(kept)).toEqual(['python', 'sql', null])

    loadGuesses(present(dir))
    const guess = vi.mocked(detectLanguage)
    guess.mockClear()
    expect(snapshotCode('code', undefined, PYTHON)).toEqual({ codeLanguage: 'python' })
    expect(snapshotCode('code', undefined, WEAK)).toEqual({})
    expect(guess).not.toHaveBeenCalled()
    snapshotCode('code', undefined, `${SQL}\n`)
    expect(guess).toHaveBeenCalledTimes(1)
  })

  it('writes only after a build that made guesses', async () => {
    launch()
    snapshotCode('code', undefined, PYTHON)
    await saveGuesses()
    writeFileSync(file(), '{}')
    snapshotCode('code', undefined, PYTHON)
    await saveGuesses()
    expect(readFileSync(file(), 'utf8')).toBe('{}')
  })

  it('drops the guesses no build used for longest past the cap', async () => {
    launch()
    // The cap is the case, not the guess: a cheap stand-in for 20,000 of them.
    const guess = vi.mocked(detectLanguage)
    const real = await vi.importActual<typeof import('@aleph/shared/code-detect')>('@aleph/shared/code-detect')
    guess.mockImplementation(() => null)
    const texts = Array.from({ length: GUESSES_KEPT + 2 }, (_, i) => `text number ${i} of the many`)
    for (const t of texts.slice(0, GUESSES_KEPT)) snapshotCode('code', undefined, t)
    snapshotCode('code', undefined, present(texts[0]))
    for (const t of texts.slice(GUESSES_KEPT)) snapshotCode('code', undefined, t)
    await saveGuesses()
    const kept = JSON.parse(readFileSync(file(), 'utf8')) as Record<string, unknown>
    expect(Object.keys(kept)).toHaveLength(GUESSES_KEPT)
    guess.mockImplementation(real.detectLanguage)
    loadGuesses(present(dir))
    guess.mockClear()
    snapshotCode('code', undefined, present(texts[0]))
    expect(guess).not.toHaveBeenCalled()
    snapshotCode('code', undefined, present(texts[1]))
    expect(guess).toHaveBeenCalledTimes(1)
  })

  it('ignores a file that is corrupt, of the wrong shape or missing', () => {
    launch()
    for (const body of ['{ not json', '[1,2]', '"x"', '{"a":"cobol","b":5}']) {
      writeFileSync(file(), body)
      expect(() => {
        loadGuesses(present(dir))
      }).not.toThrow()
      const guess = vi.mocked(detectLanguage)
      guess.mockClear()
      expect(snapshotCode('code', undefined, PYTHON)).toEqual({ codeLanguage: 'python' })
      expect(guess).toHaveBeenCalledTimes(1)
      forgetGuesses()
    }
    expect(() => {
      loadGuesses(join(present(dir), 'missing'))
    }).not.toThrow()
  })
})
