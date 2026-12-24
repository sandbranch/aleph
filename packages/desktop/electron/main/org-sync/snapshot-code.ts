// A code block's language in the phone's snapshot (backlog #1781, #1791): the
// id of the bundled language the phone colours it with, which it paints with
// the Mac's token colours. A header that names a language the Mac colours
// gives that one. A header naming none gives the language the Mac's renderer
// guesses from the code (`detectLanguage`, the same grammars, options and
// thresholds), or none when the guess is too weak. A header naming a
// language the Mac doesn't colour gives none, as it does on the Mac.
// The headers come with the one read `loadSerializeData` makes.
//
// A guess costs time, so each text's answer is kept by the sha1 of the text,
// in memory and in `code-guesses.json` in the app's data folder (never the
// workspace, which syncs), and made again only for a text not seen before. A
// weak guess is kept too, as none. The thread reads the file once, when it
// starts, and a build that made guesses writes it back, once, asynchronously.
// A missing or unreadable file means guessing again, never an error.

import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { rename, writeFile } from 'node:fs/promises'
import { CODE_KIND, CODE_LANGUAGES, codeLanguageByName, headerLanguage, type BlockKind } from '@aleph/shared'
import { detectLanguage } from '@aleph/shared/code-detect'

/** Guesses kept; past it the ones no build has used for longest go. */
export const GUESSES_KEPT = 20_000
const FILE = 'code-guesses.json'
const IDS = new Set(CODE_LANGUAGES.map((l) => l.id))

/** Each text's guess by its hash, the least recently used first. */
const guesses = new Map<string, string | null>()
let file: string | null = null
let unsaved = false

/** Read the kept guesses from the app's data folder `dir`; none when the file is missing or unreadable. */
export function loadGuesses(dir: string | null): void {
  file = dir === null ? null : `${dir}/${FILE}`
  if (file === null) return
  guesses.clear()
  unsaved = false
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'))
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return
    for (const [hash, language] of Object.entries(parsed as Record<string, unknown>)) {
      if (language === null || (typeof language === 'string' && IDS.has(language))) guesses.set(hash, language)
    }
  } catch {
    // why: a missing or unreadable file means guessing again.
    guesses.clear()
  }
}

/** Write the guesses back, once, when a build made new ones; the oldest past the cap are dropped. */
export function saveGuesses(): Promise<void> {
  if (!unsaved || file === null) return Promise.resolve()
  unsaved = false
  for (const hash of guesses.keys()) {
    if (guesses.size <= GUESSES_KEPT) break
    guesses.delete(hash)
  }
  const target = file
  const body = JSON.stringify(Object.fromEntries(guesses))
  // why: a write that fails costs only the guesses again at the next launch.
  return writeFile(`${target}.tmp`, body)
    .then(() => rename(`${target}.tmp`, target))
    .catch(() => {
      unsaved = true
    })
}

/** Forget every kept guess and the file. For tests. */
export function forgetGuesses(): void {
  guesses.clear()
  file = null
  unsaved = false
}

/** The language the renderer guesses for `text`, made only when no build has guessed this text. */
function guessedLanguage(text: string): string | null {
  const hash = createHash('sha1').update(text).digest('hex')
  const kept = guesses.get(hash)
  if (kept !== undefined) {
    guesses.delete(hash)
    guesses.set(hash, kept)
    return kept
  }
  const language = detectLanguage(text)
  guesses.set(hash, language)
  unsaved = true
  return language
}

/**
 * `{ codeLanguage }` for the code block holding `text`, whose header is `header`: the bundled
 * language the header names, else the one the Mac guesses from `text`; `{}` for none.
 */
export function snapshotCode(kind: BlockKind | undefined, header: string | undefined, text: string): { codeLanguage?: string } {
  if (kind !== CODE_KIND) return {}
  const named = headerLanguage(header)
  const language = named === null ? guessedLanguage(text) : (codeLanguageByName(named)?.id ?? null)
  return language === null ? {} : { codeLanguage: language }
}
