// The highlight.js the app colours code with, and the guess it makes for a code
// block whose header names no language (C3, docs/plans/code-and-type.md). One
// place, so the Mac's renderer and the phone's snapshot writer (backlog
// #1791) guess alike: the same 16 grammars, the same options, the same
// thresholds. A subpath of its own keeps highlight.js out of the packages
// that never colour code.

import hljs from 'highlight.js/lib/core'
import bash from 'highlight.js/lib/languages/bash'
import c from 'highlight.js/lib/languages/c'
import cpp from 'highlight.js/lib/languages/cpp'
import css from 'highlight.js/lib/languages/css'
import go from 'highlight.js/lib/languages/go'
import java from 'highlight.js/lib/languages/java'
import javascript from 'highlight.js/lib/languages/javascript'
import json from 'highlight.js/lib/languages/json'
import lisp from 'highlight.js/lib/languages/lisp'
import markdown from 'highlight.js/lib/languages/markdown'
import python from 'highlight.js/lib/languages/python'
import rust from 'highlight.js/lib/languages/rust'
import sql from 'highlight.js/lib/languages/sql'
import typescript from 'highlight.js/lib/languages/typescript'
import xml from 'highlight.js/lib/languages/xml'
import yaml from 'highlight.js/lib/languages/yaml'
import { CODE_LANGUAGES } from './code-block.js'
import { present } from './present.js'

const GRAMMARS = { bash, c, cpp, css, go, java, javascript, json, lisp, markdown, python, rust, sql, typescript, xml, yaml }
for (const [id, grammar] of Object.entries(GRAMMARS)) hljs.registerLanguage(id, grammar)
const IDS = CODE_LANGUAGES.map((l) => l.id)

/** highlight.js with the bundled grammars registered. */
export const codeHljs = hljs

/**
 * highlight.js's guess counts when it scores this much, and this much more
 * than the runner-up, unless the runner-up is kin (JavaScript and
 * TypeScript, C and C++), whose grammars score the same code alike.
 * Measured on short snippets: a guess below these reads prose as CSS.
 */
const DETECT_FLOOR = 3
const DETECT_LEAD = 1
const KIN = [
  ['javascript', 'typescript'],
  ['c', 'cpp'],
]
/** Detection reads this much of the code: enough to tell, and quick on a long block. */
const DETECT_SPAN = 2000

/** The bundled language `code` reads as, or null when nothing reads it with confidence. */
export function detectLanguage(code: string): string | null {
  const sample = code.slice(0, DETECT_SPAN)
  if (sample.replace(/\s/gu, '').length < 8) return null
  const found = hljs.highlightAuto(sample, IDS)
  if (found.language === undefined || found.relevance < DETECT_FLOOR) return null
  const second = found.secondBest
  const kin = second?.language !== undefined && KIN.some((k) => k.includes(present(found.language)) && k.includes(present(second.language)))
  if (second !== undefined && !kin && found.relevance - second.relevance < DETECT_LEAD) return null
  return found.language
}
