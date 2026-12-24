// A formula row goes by its name wherever a line names it (FX2 step 6,
// docs/plans/fx2-formula-rows.md): `labelOf` gives a link line its label,
// as it gives a code block its first line (C3). Its placement line under
// another row, and the trash file's place of a row trashed under it, read
// `Rent`, never the whole `Rent =800`.

import { describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Database } from 'better-sqlite3'
import { joinFolder } from '@aleph/org'
import {
  FILE_FORMULA_OPTIONS,
  HOME_BLOCK_ID,
  ROOT_BLOCK_ID,
  blockTitleText,
  formatOrgLink,
  formulaStoredText,
  hostTimeZone,
  linkPieces,
  present,
} from '@aleph/shared'
import { openDatabase } from '../db/index.js'
import { blockLabel } from '../services/code-blocks.js'
import { trashBlock } from '../services/trash.js'
import { nodeValueLabel } from '../services/value-labels.js'
import { loadFiles } from './load-files.js'
import { renderFolder } from './sync.js'
import { renderTrash } from './trash-render.js'

const RENT = 'f0a1e000-0000-4000-a000-000000000001'
const UNDER = 'f0a1e000-0000-4000-a000-000000000002'
const HOLDER = 'f0a1e000-0000-4000-a000-000000000003'

const drawerOf = (id: string, kind?: string) =>
  `:PROPERTIES:\n:ID: ${id}\n:CREATED: [2026-12-01 Tue 10:00]\n${kind === undefined ? '' : `:KIND: ${kind}\n`}:END:\n`

/** Home holding the formula `Rent =800` with a row under it, and a row that places it again by a link line its old text labels. */
const TEXT =
  `* Root\n${drawerOf(ROOT_BLOCK_ID)}** Home\n${drawerOf(HOME_BLOCK_ID)}` +
  `*** Rent =800\n${drawerOf(RENT, 'formula')}**** A row under it\n${drawerOf(UNDER)}` +
  `*** A holder\n${drawerOf(HOLDER)}**** [[id:${RENT}][Rent =800]]\n`

describe('a formula is named by its name wherever a line names it (FX2)', () => {
  it('its placement line under another row, and the trash file’s place of a row trashed under it', () => {
    const dir = mkdtempSync(join(tmpdir(), 'aleph-formula-lines-'))
    const db = openDatabase(dir)
    try {
      loadFiles(db, TEXT, { zone: hostTimeZone(), trash: '', now: Date.UTC(2026, 11, 3, 12) })
      expect(present(renderFolder(db).files.get('home.org'))).toContain(`\n** [[id:${RENT}][Rent]]\n`)
      trashBlock({ db, requestOrgSync: () => {} }, UNDER)
      const rendered = renderFolder(db)
      expect(renderTrash(db, rendered.written).text).toMatch(new RegExp(`:TRASHED_FROM\\+?: \\[\\[id:${RENT}\\]\\[Rent\\]\\]\\n`, 'u'))
    } finally {
      db.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

// Backlog #1849: a formula's text is drawn as typed, its name too, so its
// label keeps every character that would form Org's markup: `C++` and `+C+`
// are two labels, where Org's reading gave `C++` and `C`. Each shape
// `org-label.test.ts` covers is a formula's name, or the text after the `=`
// of a formula with no name when it holds an `=`, which ends a name. Each is
// mentioned with the label the window gives it, named by a value and placed
// by a link line, then saved and loaded again.
describe('a formula’s name whose characters form Org markup is its label as written (#1849)', () => {
  const NAMES = [
    'a *starred* word',
    'C++ vs +C+',
    '+C+',
    'a `b` c',
    '*a*\\b',
    'Q1 *[draft]*',
    '*a* [b]',
    '/usr/bin notes',
    'snake_case_name',
    '~/projects/ list',
    'a*b*c',
  ]
  const BODIES = ['2 *3* 4', '=IF(x="203";1;0)', '==x==', 'x = y = z']
  const SHAPES = [...NAMES.map((name) => [name, `${name} =1`] as const), ...BODIES.map((body) => [body, `=${body}`] as const)]
  const idOf = (role: number, i: number) => `f0a1e000-0000-4000-a${role}00-${String(i).padStart(12, '0')}`

  /** Home holding each formula, a row mentioning it, and a holder naming it by a value and placing it by a link line. */
  const text =
    `* Root\n${drawerOf(ROOT_BLOCK_ID)}** Home\n${drawerOf(HOME_BLOCK_ID)}` +
    SHAPES.map(([, typed], i) => {
      const stored = formulaStoredText(typed, FILE_FORMULA_OPTIONS)
      const link = formatOrgLink(idOf(1, i), blockTitleText({ content: stored, kind: 'formula' }))
      return (
        `*** ${stored}\n${drawerOf(idOf(1, i), 'formula')}*** see ${link} here\n${drawerOf(idOf(2, i))}*** A holder\n${drawerOf(idOf(3, i))}` +
        `**** Properties\n:PROPERTIES:\n:KIND: properties\n:END:\n***** named\n****** ${link}\n**** ${link}\n`
      )
    }).join('')

  const load = (dir: string, workspace: string): Database => {
    const db = openDatabase(dir)
    loadFiles(db, workspace, { zone: hostTimeZone(), trash: '', now: Date.UTC(2026, 11, 3, 12) })
    return db
  }
  /** The labels of the links to `id` in `saved`, each line read as the window reads it. */
  const labelsIn = (saved: string, id: string): string[] =>
    saved
      .split('\n')
      .filter((line) => line.includes(`[[id:${id}]`))
      .flatMap((line) => linkPieces(line.replace(/^\*+ /u, '')).flatMap((p) => (p.kind === 'link' && p.id === id ? [p.label] : [])))

  it('in the mention, the value and the link line a save writes, and in what a load of them reads', () => {
    const dirs = [mkdtempSync(join(tmpdir(), 'aleph-formula-labels-')), mkdtempSync(join(tmpdir(), 'aleph-formula-labels-'))]
    const dbs: Database[] = []
    try {
      dbs.push(load(present(dirs[0]), text))
      const saved = joinFolder(renderFolder(present(dbs[0])).files).text
      const again = load(present(dirs[1]), saved)
      dbs.push(again)
      SHAPES.forEach(([label], i) => {
        const id = idOf(1, i)
        // Its place in Home and in the holder, the mention, and the value.
        expect(labelsIn(saved, id), label).toEqual([label, label, label, label])
        const node = again.prepare('SELECT content, kind FROM blocks WHERE id = ?').get(id) as { content: string; kind: string }
        expect(blockLabel(node.content, node.kind), label).toBe(label)
        expect(nodeValueLabel(node.content, node.kind), label).toBe(label)
        const mention = again.prepare('SELECT content FROM blocks WHERE id = ?').pluck().get(idOf(2, i)) as string
        expect(
          linkPieces(mention).flatMap((p) => (p.kind === 'link' ? [p.label] : [])),
          label,
        ).toEqual([label])
      })
    } finally {
      for (const db of dbs) db.close()
      for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
    }
  })
})
