// Writes `src/unicode-17.ts`: the code point ranges of every Unicode property the
// display name's rules read (docs/formats/signed-block.md). The rules read this
// table and not the engine's own data, so that every reader gives one verdict
// whatever Unicode version its engine carries. It reads the engine it runs on,
// so it runs only on one that carries Unicode 17.0: Node 24, or Electron 44's
// own Node where the machine's is newer. In packages/shared:
//   pnpm unicode-table                                            on Node 24
//   ELECTRON_RUN_AS_NODE=1 ../desktop/node_modules/.bin/electron scripts/unicode-table.ts

import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

if (process.versions.unicode !== '17.0') {
  throw new Error(
    `The table is Unicode 17.0, and this engine carries ${String(process.versions.unicode)}. Run it with Electron's Node, as the header of this script says.`,
  )
}

/** Each property by the name the table exports it under, with the doc comment it gets there. */
const PROPERTIES: ReadonlyArray<readonly [name: string, what: string, test: RegExp]> = [
  ['CONTROL', 'Control characters (general category Cc).', /\p{Cc}/u],
  ['FORMAT', 'Format characters (general category Cf).', /\p{Cf}/u],
  ['LINE_SEPARATOR', 'The line separator (general category Zl).', /\p{Zl}/u],
  ['PARAGRAPH_SEPARATOR', 'The paragraph separator (general category Zp).', /\p{Zp}/u],
  ['PRIVATE_USE', 'Private-use characters (general category Co).', /\p{Co}/u],
  ['UNASSIGNED', 'Code points Unicode 17.0 assigns no character (general category Cn).', /\p{Cn}/u],
  ['WHITE_SPACE', 'White space (the property White_Space).', /\p{White_Space}/u],
  ['DEFAULT_IGNORABLE', 'Code points that show as nothing (the property Default_Ignorable_Code_Point).', /\p{Default_Ignorable_Code_Point}/u],
]

const hex = (codePoint: number): string => codePoint.toString(16).toUpperCase()

/** The runs of code points that pass `test`, each written as `first-last`, or as `first` alone for a run of one. */
function rangesOf(test: RegExp): string[] {
  const out: string[] = []
  let first = -1
  for (let codePoint = 0; codePoint <= 0x110000; codePoint++) {
    const inside = codePoint <= 0x10ffff && test.test(String.fromCodePoint(codePoint))
    if (inside && first < 0) first = codePoint
    if (!inside && first >= 0) {
      out.push(first === codePoint - 1 ? hex(first) : `${hex(first)}-${hex(codePoint - 1)}`)
      first = -1
    }
  }
  return out
}

/** `ranges` as lines of at most 150 characters, so a change to the table reads as a few changed lines. */
function wrapped(ranges: string[]): string {
  const lines: string[] = []
  for (const range of ranges) {
    const last = lines.at(-1)
    if (last !== undefined && last.length + range.length < 150) lines[lines.length - 1] = `${last} ${range}`
    else lines.push(range)
  }
  return lines.join('\n')
}

const HEADER = `// Written by scripts/unicode-table.ts. Don't edit it: run that script again on an
// engine that carries Unicode 17.0, as its header says.
// Each export lists the code points of one property in Unicode 17.0, as hex
// ranges set apart by white space. A move to a later Unicode version changes the
// name's verdicts, so it is a change of the format with its own vectors.
`

const tables = PROPERTIES.map(([name, what, test]) => `/** ${what} */\nexport const ${name} = \`\n${wrapped(rangesOf(test))}\n\`\n`)
writeFileSync(join(import.meta.dirname, '../src/unicode-17.ts'), [HEADER, ...tables].join('\n'))
