// The node a load writes in a done task's Boolean field that holds nothing (backlog #1961). Its id is worked out from the
// task and the field (`loadedValueId`, `services/tag-tasks.ts`), so two loads of one text, on one computer or on two,
// build the same node. Before, each load gave it a random id, and the two differed until a save wrote one down.
//
// The cases here are the ones where that id is already in use, or was: in the Trash, on a row of its own, linked from a
// text, and on a node the session let go, which no file holds. In each, one heading holds an id across the folder and
// the trash file, and a reload builds what a load does.

import { describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Database } from 'better-sqlite3'
import { present } from '@aleph/shared'
import { openDatabase } from '../db/index.js'
import { exchange, rebuiltFrom, same, savedTexts, withDevices } from '../../../test-support/devices.js'
import { idsOf, load, saved } from '../../../test-support/reload-harness.js'
import { removeValue } from '../services/value-removal.js'
import { loadBroadcast, loadFiles } from './load-files.js'
import { reloadByHeading } from './reload-plan.js'
import type { WorkspaceTexts } from './reload-types.js'

const STAMP = '[2026-09-30 Wed 12:00]'
const CHORE = 'fa000000-0000-4000-a000-000000000001'
const FINISHED = 'fb000000-0000-4000-a000-000000000001'
const PAID = 'fb000000-0000-4000-a000-000000000002'
const WATER = 'fd000000-0000-4000-a000-000000000001'
const SHELF = 'fd000000-0000-4000-a000-000000000002'

const h = (level: number, title: string, id: string, extra = '') =>
  `${'*'.repeat(level)} ${title}\n:PROPERTIES:\n:ID: ${id}\n:CREATED: ${STAMP}\n:UPDATED: ${STAMP}\n${extra}:END:\n`

/** #chore's box sets `finished`, a Boolean. "Water the plants" is a chore, its field empty. */
const source = (keyword: 'TODO' | 'DONE'): string =>
  h(1, 'Root', '00000000-0000-0000-0000-000000000001') +
  h(2, 'Home', '00000000-0000-0000-0000-000000000008') +
  h(3, `${keyword} Water the plants  :chore:`, WATER) +
  h(3, 'Shelf', SHELF) +
  h(2, 'Tags', '00000000-0000-0000-0000-000000000004') +
  h(3, 'chore', CHORE, `:COLOR: teal\n:TASK: on\n:TASK_FIELD: [[id:${FINISHED}][finished]]\n`) +
  h(4, 'Fields', 'fe000000-0000-4000-a000-000000000001', ':KIND: fields\n') +
  `***** [[ref:${FINISHED}][finished]]\n***** [[ref:${PAID}][paid]]\n` +
  h(2, 'Properties', '00000000-0000-0000-0000-000000000005') +
  h(3, 'finished', FINISHED, ':TYPE: boolean\n:MULTI: false\n') +
  h(3, 'paid', PAID, ':TYPE: boolean\n:MULTI: false\n')

const DAY = 24 * 3600 * 1000
const NOW = Date.UTC(2026, 10, 5, 12)

/** `fn` with a folder for its indexes, gone after it. */
async function withRoot<T>(fn: (root: string) => T | Promise<T>): Promise<T> {
  const root = mkdtempSync(join(tmpdir(), 'aleph-loaded-value-'))
  try {
    return await fn(root)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

/** `texts` loaded into an index of its own, read by `fn`, and closed. */
function loaded<T>(root: string, name: string, texts: WorkspaceTexts, fn: (db: Database) => T): T {
  const db = load(texts, join(root, name))
  try {
    return fn(db)
  } finally {
    db.close()
  }
}

/** The task's `finished` values: each node's id and text. */
const values = (db: Database) =>
  db
    .prepare(
      `SELECT v.id AS value, b.id, b.content FROM block_properties bp JOIN block_property_values v ON v.property_id = bp.id
         JOIN blocks b ON b.id = v.ref_block_id WHERE bp.block_id = ? AND bp.property_id = ? ORDER BY v.position`,
    )
    .all(WATER, FINISHED) as Array<{ value: string; id: string; content: string }>

const valueNode = (db: Database): string => {
  const held = values(db)
  expect(held.map((v) => v.content)).toEqual(['true'])
  return present(held[0]).id
}

/**
 * Every row of every table, ids included. Left out: the ids of placements and of value rows, which every load makes
 * afresh for every row and no file holds, and the load's clock: `now`, and the time a placement was made, which
 * the file doesn't hold either. The task's edited time is that clock too, since the load set its field.
 */
function everyRow(db: Database, now: number): string[] {
  const made = new Set(db.prepare('SELECT id FROM placements UNION SELECT id FROM block_property_values').pluck().all())
  const tables = db
    .prepare("SELECT name FROM pragma_table_list WHERE schema = 'main' AND type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .pluck()
    .all() as string[]
  const clock = new Set<unknown>([now, ...db.prepare('SELECT created_at FROM placements').pluck().all()])
  const plain = (_key: string, v: unknown) => {
    if (typeof v === 'string' && made.has(v)) return '<a row>'
    return clock.has(v) ? '<now>' : v
  }
  return tables.flatMap((t) =>
    db
      .prepare(`SELECT * FROM "${t}"`)
      .all()
      .map((row) => `${t} ${JSON.stringify(row, plain)}`)
      .sort(),
  )
}

/** Once each: no id heads two headings across the folder's files and its trash file. */
const onceEach = (texts: WorkspaceTexts) => {
  const ids = [...idsOf(texts.text), ...idsOf(texts.trash)]
  expect(ids.filter((id, i) => ids.indexOf(id) !== i)).toEqual([])
}

const ticked = (texts: WorkspaceTexts): WorkspaceTexts => {
  expect(texts.text).toContain('TODO Water the plants')
  return { ...texts, text: texts.text.replace('TODO Water the plants', 'DONE Water the plants') }
}

/** Two loads of `texts` name one node, and its files hold each id once, then load as the same node. Its id. */
function sameAtEachLoad(root: string, texts: WorkspaceTexts): string {
  const first = loaded(root, 'one', texts, (db) => ({ node: valueNode(db), files: saved(db) }))
  expect(loaded(root, 'two', texts, valueNode)).toBe(first.node)
  onceEach(first.files)
  expect(loaded(root, 'saved', first.files, valueNode)).toBe(first.node)
  return first.node
}

describe("the node a load writes in a done task's empty Boolean field (#1961)", () => {
  it('two loads of one text, a day apart, build the same index, ids included', () =>
    withRoot((root) => {
      const read = (name: string, now: number) => {
        const db = openDatabase(join(root, name))
        try {
          loadFiles(db, source('DONE'), { zone: 'Europe/Lisbon', trash: '', now })
          valueNode(db)
          return everyRow(db, now)
        } finally {
          db.close()
        }
      }
      expect(read('second', NOW + DAY)).toEqual(read('first', NOW))
    }))

  it('each task and each field has a node of its own, made when the task was', () =>
    withRoot((root) => {
      const both = source('DONE')
        .replace('Shelf', 'DONE Shelf  :chore:mending:')
        .replace(
          '** Properties',
          `${h(3, 'mending', 'fa000000-0000-4000-a000-000000000002', `:COLOR: red\n:TASK: on\n:TASK_FIELD: [[id:${PAID}][paid]]\n`)}** Properties`,
        )
      const made = loaded(root, 'index', { text: both, trash: '' }, (db) =>
        db
          .prepare(
            `SELECT bp.block_id AS task, bp.property_id AS field, b.id AS node, b.created_at - t.created_at AS later
               FROM block_property_values v JOIN block_properties bp ON bp.id = v.property_id
               JOIN blocks b ON b.id = v.ref_block_id JOIN blocks t ON t.id = bp.block_id ORDER BY task, field`,
          )
          .all(),
      ) as Array<{ task: string; field: string; node: string; later: number }>
      expect(made.map((m) => [m.task, m.field, m.later])).toEqual([
        [WATER, FINISHED, 0],
        [SHELF, FINISHED, 0],
        [SHELF, PAID, 0],
      ])
      expect(new Set(made.map((m) => m.node)).size).toBe(3)
    }))

  it('the value deleted earlier and still in the Trash keeps its id there, and the field gets another', () =>
    withRoot((root) => {
      const { was, texts } = loaded(root, 'session', { text: source('DONE'), trash: '' }, (db) => {
        const [value] = values(db)
        const taken = removeValue({ db, requestOrgSync: () => {} }, present(value).value, true)
        expect(taken.trashed).toBe(present(value).id)
        return { was: present(value).id, texts: saved(db) }
      })
      expect(idsOf(texts.trash)).toEqual([was])
      expect(sameAtEachLoad(root, ticked(texts))).not.toBe(was)
      expect(loaded(root, 'trash', ticked(texts), (db) => idsOf(saved(db).trash))).toEqual([was])
    }))

  it('the value deleted for good leaves its id free, and the field takes it again', () =>
    withRoot((root) => {
      const node = loaded(root, 'before', { text: source('DONE'), trash: '' }, valueNode)
      expect(sameAtEachLoad(root, ticked({ text: source('TODO'), trash: '' }))).toBe(node)
    }))

  it('the value given a row of its own outside Aleph keeps its id, and the field gets another', () =>
    withRoot((root) => {
      const node = loaded(root, 'before', { text: source('DONE'), trash: '' }, valueNode)
      const texts = { text: source('DONE').replace(h(3, 'Shelf', SHELF), h(3, 'Shelf', SHELF) + h(4, 'true', node)), trash: '' }
      expect(sameAtEachLoad(root, texts)).not.toBe(node)
    }))

  it('a text still linking the value gone keeps its id, and the field gets another', () =>
    withRoot((root) => {
      const node = loaded(root, 'before', { text: source('DONE'), trash: '' }, valueNode)
      const texts = { text: source('DONE').replace('Shelf', `Shelf, as [[id:${node}][true]] says`), trash: '' }
      expect(sameAtEachLoad(root, texts)).not.toBe(node)
    }))

  for (const [what, trashNode] of [
    ['let go by the session, in no file', false],
    ['in the Trash', true],
  ] as const) {
    it(`a reload with the earlier value ${what} names the node a load of the files names`, () =>
      withRoot((root) => {
        const { reloaded, texts } = loaded(root, 'session', { text: source('DONE'), trash: '' }, (db) => {
          const value = present(values(db)[0])
          removeValue({ db, requestOrgSync: () => {} }, value.value, trashNode)
          expect(db.prepare('SELECT 1 FROM blocks WHERE id = ?').pluck().get(value.id), 'the index holds it').toBe(1)
          const before = saved(db)
          const after = ticked(before)
          expect(reloadByHeading(db, before, after, { syncTagTemplate: loadBroadcast, now: NOW }).ok).toBe(true)
          return { reloaded: { node: valueNode(db), files: saved(db) }, texts: after }
        })
        onceEach(reloaded.files)
        expect(reloaded.node).toBe(sameAtEachLoad(root, texts))
      }))
  }

  it('two computers that load the same files apart hold one node, and one value, once they meet', () =>
    withDevices(
      (a, b) => {
        const texts = ticked(savedTexts(a))
        for (const d of [a, b]) rebuiltFrom(d, texts)
        const node = valueNode(a.ctx.db)
        expect(valueNode(b.ctx.db)).toBe(node)
        exchange([a, b])
        same(a, b, 'after they meet')
        for (const d of [a, b]) expect(valueNode(d.ctx.db)).toBe(node)
      },
      [true, true],
      source('TODO'),
    ))
})
